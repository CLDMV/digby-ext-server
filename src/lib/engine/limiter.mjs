/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/limiter.mjs
 *	@Date: 2026-12-22T23:00:06-08:00 (1798009206)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-22T23:00:06-08:00 (1798009206)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Response rate limiting (CLDMV/digby#13, section 9.1). UDP only. A bucket is a client network, a result kind
 * and a name. It gains `rrl.rate` a second up to `rrl.rate`, loses 1 per reply, and can go down to `-(window * rate)`;
 * below zero is limited. Every `rrl.slip`-th limited reply is sent truncated, the rest are dropped.
 */

import { inRange, network, parseRange } from "./address.mjs";

const MAX_BUCKETS = 65536;

/**
 * Create the limiter.
 * @param {{ clock: { now: () => number }, policy: { rrl: { rate: number, window: number, slip: number, exempt: string[] } } }} deps
 * @returns {{
 *   take: (args: { address: Uint8Array, limit: { kind: string, name?: string }, internal: boolean, cookie: string, transport: string }) => "pass"|"drop"|"slip",
 *   configure: (policy: object) => void,
 *   size: () => number
 * }}
 */
export function createLimiter({ clock, policy }) {
	/** Map keeps insertion order, so the first key is the least recently used bucket. */
	const buckets = new Map();
	let rate = 0;
	let span = 0;
	let slip = 0;
	let exempt = [];

	const configure = (next) => {
		rate = next.rrl.rate;
		span = next.rrl.window;
		slip = next.rrl.slip;
		exempt = next.rrl.exempt.map(parseRange);
		if (rate === 0) buckets.clear();
	};
	configure(policy);

	return {
		take({ address, limit, internal, cookie, transport }) {
			if (rate === 0 || transport !== "udp" || internal || cookie === "valid") return "pass";
			for (const range of exempt) if (inRange(address, range)) return "pass";

			const now = clock.now();
			const key = `${network(address)}|${limit.kind}|${limit.name ?? ""}`;
			let bucket = buckets.get(key);
			if (bucket === undefined) {
				bucket = { tokens: rate, at: now, limited: 0 };
				if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value);
			} else {
				buckets.delete(key);
				bucket.tokens = Math.min(rate, bucket.tokens + (Math.max(0, now - bucket.at) * rate) / 1000);
				if (now > bucket.at) bucket.at = now;
			}
			buckets.set(key, bucket);

			bucket.tokens = Math.max(-span * rate, Math.min(rate, bucket.tokens) - 1);
			if (bucket.tokens >= 0) {
				bucket.limited = 0;
				return "pass";
			}
			bucket.limited++;
			return slip > 0 && bucket.limited % slip === 0 ? "slip" : "drop";
		},
		configure,
		size: () => buckets.size
	};
}
