/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/s10-env.mjs
 *	@Date: 2026-12-25T20:32:50-08:00 (1798259570)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:32:50-08:00 (1798259570)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What the rows of `lookup` (CLDMV/digby#13, slice S10) have in common, over the engine of `s7b-env.mjs`: a views
 * snapshot that names its views, a lookup whose calls are let go, and a lookup's reply in the form a packet's is read in.
 */

import { LANC, OUT, env, short, text } from "./s7b-env.mjs";

export const APP = "www.example.net.";
export const A = 1;

/** A views snapshot as views pushes it: the views by name beside `classify`. Clients of `10.0.11.x` are outside. */
export const named = ({ version = 1, lan = LANC, seen = null } = {}) =>
	Object.freeze({
		version,
		views: Object.freeze({ lan: Object.freeze({ recursion: true, internal: true }), guest: Object.freeze({ recursion: false, internal: false }) }),
		classify: (address) => {
			seen?.push(address);
			return address.startsWith("10.0.11.") ? OUT : lan;
		}
	});

/** An engine with that snapshot. */
export const world = (args = {}) => env({ views: named(), ...args });

/** What a lookup is asked, a client on the LAN looking for an outside name unless the row says otherwise. */
export const question = (over = {}) => {
	const q = { name: APP, type: A, client: "10.0.10.50", listener: "lan", ...over };
	if (over.view !== undefined && !Object.hasOwn(over, "client")) delete q.client;
	return q;
};

/** Ask, let every call end with what `give` answers or throws, and give the lookup's reply or rejection. */
export async function looked(api, over = {}, give = undefined) {
	const out = api.engine.lookup(question(over));
	// handled when it is awaited below
	out.catch(() => {});
	await api.pump(give);
	return out;
}

/** A lookup's reply in the form `shown` gives a packet's. */
export const told = (reply) => ({
	rcode: reply.rcode,
	ad: reply.flags.includes("ad"),
	answers: reply.answers.map(text),
	authorities: reply.authorities.map(text),
	error: reply.error === null ? [] : [reply.error.code]
});

/** It in one line. */
export const line = (reply) => short(told(reply));
