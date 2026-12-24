/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s7b-network-rows.mjs
 *	@Date: 2026-12-23T20:00:00-08:00 (1798084800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T20:00:00-08:00 (1798084800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Rule 13 of slice S7b (CLDMV/digby#13): the engine hands `clientKey` (CLDMV/digby#80) to its misses, so an outside IPv6
 * client's waiting questions count per /56 and every internal client counts alone. Each row is `{ title, run, expect, timeout }`.
 */

import { OUT, env, settle, short, sides } from "../helpers/s7b-env.mjs";

export const rows = [];
const row = (title, run, expect, timeout = 10_000) => rows.push({ title, run, expect, timeout });

/** The n-th address of the /56 `2001:db8:0:00xx::/56`, each in a /64 of its own. */
const inside = (n) => ({ address: `2001:db8:0:${n.toString(16)}::1`, port: 40000 });
const views = (client) => Object.freeze({ version: 1, classify: () => client });

/** 101 addresses ask one each and none is answered yet; then one of the next /56. */
async function crowd(client) {
	const api = await env({ views: views(client) });
	for (let n = 1; n <= 101; n++) api.ask({ name: `a${n}.example.net.` }, inside(n));
	// a refusal is sent a microtask after the question, and no call is let go
	await settle();
	const early = api.replies().map(short);
	api.ask({ name: "next.example.net." }, inside(256));
	const waiting = api.engine.status().pending.total;
	await api.pump();
	return { early, waiting, refused: api.counters().pending.refused };
}

row(
	"rule 13: 101 addresses of one outside /56, the last is refused; internal clients count one by one",
	async () => ({ outside: await crowd(OUT), internal: await crowd(Object.freeze({ ...sides().classify("10.0.10.1"), internal: true })) }),
	{ outside: { early: ["2 []"], waiting: 101, refused: 1 }, internal: { early: [], waiting: 102, refused: 0 } },
	30_000
);
