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
 * @fileoverview Response rate limiting (CLDMV/digby#13, section 9.1). Only where `TRANSPORTS` says `limited`, which is UDP. A bucket is a client network, a result kind
 * and a name. It gains `rrl.rate` a second up to `rrl.rate`, loses 1 per reply, and can go down to `-(window * rate)`;
 * below zero is limited. Every `rrl.slip`-th limited reply is sent truncated, the rest are dropped. The count of limited
 * replies goes on across a pass, as section 9.1 reads: it is the bucket's, not the burst's.
 */

import { inRange, network, parseRange } from "./address.mjs";
import { TRANSPORTS } from "./transport.mjs";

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
	/**
	 * Buckets by key. The use order is a doubly linked list through the buckets, `ends` being both its head and its tail:
	 * `ends.next` is the least recently used and `ends.prev` the most recent. Using a bucket moves it in the list and leaves
	 * the map alone, since a map that has keys deleted and added on every call slows down as it fills.
	 */
	const buckets = new Map();
	const ends = { prev: null, next: null };
	ends.prev = ends.next = ends;
	const unlink = (bucket) => {
		bucket.prev.next = bucket.next;
		bucket.next.prev = bucket.prev;
	};
	const append = (bucket) => {
		bucket.prev = ends.prev;
		bucket.next = ends;
		ends.prev.next = bucket;
		ends.prev = bucket;
	};
	let rate = 0;
	let span = 0;
	let slip = 0;
	let exempt = [];

	const configure = (next) => {
		rate = next.rrl.rate;
		span = next.rrl.window;
		slip = next.rrl.slip;
		exempt = next.rrl.exempt.map(parseRange);
		if (rate === 0) {
			buckets.clear();
			ends.prev = ends.next = ends;
		}
	};
	configure(policy);

	return {
		take({ address, limit, internal, cookie, transport }) {
			if (rate === 0 || !TRANSPORTS[transport].limited || internal || cookie === "valid") return "pass";
			for (const range of exempt) if (inRange(address, range)) return "pass";

			const now = clock.now();
			const key = `${network(address)}|${limit.kind}|${limit.name ?? ""}`;
			let bucket = buckets.get(key);
			if (bucket === undefined) {
				if (buckets.size >= MAX_BUCKETS) {
					const oldest = ends.next;
					unlink(oldest);
					buckets.delete(oldest.key);
				}
				bucket = { key, tokens: rate, at: now, limited: 0, prev: null, next: null };
				buckets.set(key, bucket);
			} else {
				unlink(bucket);
				bucket.tokens = Math.min(rate, bucket.tokens + (Math.max(0, now - bucket.at) * rate) / 1000);
				if (now > bucket.at) bucket.at = now;
			}
			append(bucket);

			bucket.tokens = Math.max(-span * rate, Math.min(rate, bucket.tokens) - 1);
			if (bucket.tokens >= 0) return "pass";
			bucket.limited++;
			return slip > 0 && bucket.limited % slip === 0 ? "slip" : "drop";
		},
		configure,
		size: () => buckets.size
	};
}
