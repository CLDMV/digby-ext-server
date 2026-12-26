/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/s7c-env.mjs
 *	@Date: 2026-12-25T18:00:00-08:00 (1798250400)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T18:00:00-08:00 (1798250400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What the rows of slice S7c (CLDMV/digby#13) have in common: two engines over the same zones and the same resolver,
 * asked the same questions at the same times. The second has one more switched-off zone that no row asks about, which is enough
 * for every answer of the resolver to be put together anew (`briefs`), so its replies are the long way's.
 */

import { env, lan, shown } from "./s7b-env.mjs";
import { indexOf } from "./s3-zones.mjs";

/** The switched-off zone of the second engine. No question, signer or denied name of a row is at, above or below it. */
export const OFF = Object.freeze([Object.freeze({ zone: "off.example.org.", hidden: false })]);

/**
 * Two engines: `fast` may send a stored body, `slow` never does.
 * @param {object} args
 * @param {object} args.seen - the row's count of `cache.body` calls, `{ bodies }`
 * @param {object[]} [args.zones]
 * @param {object[]} [args.disabled] - switched off in both
 * @returns {Promise<object>} with `ask`, `advance`, `push`, `fast` and `slow`
 */
export async function pair({ seen, zones = [], disabled = [], ...more }) {
	const indexes = (list, off, wrap = (index) => index) => [wrap(indexOf(list, { disabled: off })), wrap(indexOf(list, { disabled: [...off, ...OFF] }))];
	const [first, second] = indexes(zones, disabled);
	const fast = await env({ ...more, index: first });
	const slow = await env({ ...more, index: second });

	async function one(api, over, source) {
		const sent = api.channel.sent.length;
		const bodies = seen.bodies;
		api.ask(over, source);
		await api.pump();
		const bytes = api.channel.sent.length > sent ? api.channel.sent.at(-1).bytes : null;
		return { bytes: bytes === null ? null : Buffer.from(bytes).toString("hex"), reply: bytes === null ? null : shown(bytes), bodies: seen.bodies - bodies };
	}

	return {
		fast,
		slow,
		/**
		 * One question to both.
		 * @returns {Promise<{ reply: object, same: boolean, bodies: number[] }>} the fast engine's reply, whether the octets of both
		 *   are the same, and how many stored bodies each sent
		 */
		async ask(over, source = lan()) {
			const a = await one(fast, over, source);
			const b = await one(slow, over, source);
			return { reply: a.reply, same: a.bytes === b.bytes, bodies: [a.bodies, b.bodies] };
		},
		advance(ms) {
			fast.clock.advance(ms);
			slow.clock.advance(ms);
		},
		/** New zones for both; `wrap` is put round each index (holds), `off` are the zones switched off from now on. */
		push(list, wrap, off = disabled) {
			const [a, b] = indexes(list, off, wrap);
			fast.push(a);
			slow.push(b);
		}
	};
}

/** The one mock every file of the slice uses: count the calls of `cache.body`. */
export function counting(real, seen) {
	return {
		...real,
		createCache(options) {
			const cache = real.createCache(options);
			return {
				...cache,
				body(entry) {
					seen.bodies++;
					return cache.body(entry);
				}
			};
		}
	};
}
